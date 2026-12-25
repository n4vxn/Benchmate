import { useCallback, useEffect, useRef, useState } from 'react';
import { Microphone, Stop } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { transcribeVoiceQuestion } from '../../lib/audio';

export interface VoiceMicButtonProps {
  disabled?: boolean;
  onTranscript: (text: string) => void;
  className?: string;
}

/**
 * Compact mic button for Voice Q&A.
 * Records a short audio question via MediaRecorder and transcribes it using
 * Sarvam Saaras v4 (supports code-mixed Hindi/Tamil/English!).
 */
export function VoiceMicButton({ disabled, onTranscript, className }: VoiceMicButtonProps) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const startedAtRef = useRef<number>(0);
  const streamRef = useRef<MediaStream | null>(null);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => () => stopStream(), [stopStream]);

  const stopAndTranscribe = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    recorder.stop();
    setRecording(false);
  }, []);

  const startRecording = useCallback(async () => {
    if (disabled || recording || transcribing) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      toast.error('Microphone access is not available in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : undefined;
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      startedAtRef.current = Date.now();

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };

      recorder.onstop = () => {
        stopStream();
        const durationSec = Math.max(0.5, (Date.now() - startedAtRef.current) / 1000);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        chunksRef.current = [];
        if (blob.size < 200) return;
        setTranscribing(true);
        void transcribeVoiceQuestion(blob, durationSec)
          .then((text) => {
            if (text) onTranscript(text);
            else toast.info('No speech detected — try speaking a little closer to the mic.');
          })
          .catch((error) => {
            toast.error(error instanceof Error ? error.message : 'Could not transcribe voice question.');
          })
          .finally(() => setTranscribing(false));
      };

      recorder.start();
      setRecording(true);
    } catch (error) {
      stopStream();
      toast.error(
        error instanceof Error
          ? `Microphone error: ${error.message}`
          : 'Could not access your microphone.',
      );
    }
  }, [disabled, onTranscript, recording, stopStream, transcribing]);

  return (
    <Button
      type="button"
      variant={recording ? 'destructive' : 'outline'}
      size="icon"
      disabled={disabled || transcribing}
      onClick={() => (recording ? stopAndTranscribe() : void startRecording())}
      aria-label={recording ? 'Stop recording voice question' : 'Ask by voice (Saaras v4)'}
      title={
        transcribing
          ? 'Transcribing with Saaras v4…'
          : recording
            ? 'Tap to stop & transcribe'
            : 'Ask by voice (Hinglish, Tamil, English via Saaras v4)'
      }
      className={`size-9 shrink-0 rounded-full ${recording ? 'animate-pulse' : ''} ${className ?? ''}`}
    >
      {transcribing ? (
        <Spinner className="size-4" />
      ) : recording ? (
        <Stop size={16} weight="fill" className="size-4" aria-hidden="true" />
      ) : (
        <Microphone size={16} weight="duotone" className="size-4" aria-hidden="true" />
      )}
    </Button>
  );
}
