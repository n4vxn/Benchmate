import { useState, type ImgHTMLAttributes, type ReactNode } from 'react';
import { isSafeHttpUrl, isSafeImageDataUrl } from '../../../shared/ui-utils';

interface SafeImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src: string | null | undefined;
  fallback?: ReactNode;
}

/**
 * Renders only local data-image URLs or https images. Captured frames are
 * inline `data:image/...` URLs; anything else falls back safely.
 */
export function SafeImage({ src, alt = '', fallback = null, onError, ...rest }: SafeImageProps) {
  const [failed, setFailed] = useState(false);
  const safe = typeof src === 'string' && (isSafeImageDataUrl(src) || isSafeHttpUrl(src));
  if (!safe || failed) return <>{fallback}</>;
  return (
    <img
      {...rest}
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={(event) => {
        setFailed(true);
        onError?.(event);
      }}
    />
  );
}
