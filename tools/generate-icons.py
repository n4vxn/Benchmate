#!/usr/bin/env python3
"""Generate simple, dependency-free PNG icons for the unpacked extension."""
import struct, zlib, os

def png_bytes(width, height, pixels):
    stride = width * 4
    raw = b''.join(b'\x00' + bytes(pixels[y * stride:(y + 1) * stride]) for y in range(height))
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

def lerp(a, b, t): return a + (b - a) * t

def render(size):
    ss = 4
    n = size * ss
    px = bytearray(n * n * 4)
    for y in range(n):
        for x in range(n):
            u, v = (x + 0.5) / n, (y + 0.5) / n
            # rounded square mask
            r = 0.22
            dx = max(abs(u - 0.5) - (0.5 - r), 0)
            dy = max(abs(v - 0.5) - (0.5 - r), 0)
            inside = (dx * dx + dy * dy) <= r * r
            i = (y * n + x) * 4
            if not inside:
                continue
            # indigo -> violet gradient
            c1, c2 = (49, 46, 129), (124, 58, 237)
            t = max(0.0, min(1.0, 0.65 * u + 0.35 * v))
            R, G, B = (int(lerp(c1[k], c2[k], t)) for k in range(3))
            # soft top-left highlight
            hl = max(0.0, 1.0 - ((u - 0.28) ** 2 + (v - 0.22) ** 2) ** 0.5 * 2.2)
            R, G, B = int(lerp(R, 255, hl * 0.16)), int(lerp(G, 255, hl * 0.16)), int(lerp(B, 255, hl * 0.16))
            # white play triangle (centered slightly left)
            tx, ty = (u - 0.40) / 0.26, (v - 0.5) / 0.30
            play = tx >= 0 and tx <= 1 and abs(ty) <= (1 - tx) * 1.0
            # three short note bars, lower right
            bars = []
            for k, (bx, by, bw, bh) in enumerate([(0.60, 0.60, 0.065, 0.20), (0.70, 0.52, 0.065, 0.28), (0.80, 0.42, 0.065, 0.38)]):
                bars.append(bx <= u <= bx + bw and by <= v <= by + bh)
            if play:
                R, G, B = 255, 255, 255
            elif any(bars):
                R, G, B = 224, 231, 255
            px[i:i+4] = bytes((R, G, B, 255))
    # downsample box filter
    out = bytearray(size * size * 4)
    for y in range(size):
        for x in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    j = ((y * ss + sy) * n + (x * ss + sx)) * 4
                    for k in range(4):
                        acc[k] += px[j + k]
            i = (y * size + x) * 4
            cnt = ss * ss
            out[i:i+4] = bytes((min(255, round(acc[0]/cnt)), min(255, round(acc[1]/cnt)), min(255, round(acc[2]/cnt)), round(acc[3]/cnt)))
    return png_bytes(size, size, out)

if __name__ == '__main__':
    os.makedirs('public/icons', exist_ok=True)
    for s in (16, 32, 48, 128):
        with open(f'public/icons/icon{s}.png', 'wb') as f:
            f.write(render(s))
        print('wrote', f'public/icons/icon{s}.png')
