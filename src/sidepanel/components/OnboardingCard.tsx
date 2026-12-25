import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  Eye,
  EyeSlash,
  Key,
  Play,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { ActionSwapBlurIcon, ActionSwapBlurText } from '@/components/beui/action-swap-blur';
import { Magnetic } from '@/components/beui/magnetic';
import { TextReveal } from '@/components/beui/text-reveal';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from '@/components/ui/field';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { LANGUAGE_OPTIONS, type AppSettings } from '../../shared/settings';
import type { TranscriptMode } from '../../shared/types';
import {
  AUDIO_HANDLING_OPTIONS,
  audioHandlingFromSettings,
  type AudioHandlingPreset,
} from '../lib';
import { IconSwap } from './IconSwap';

interface OnboardingCardProps {
  settings: AppSettings;
  saving: boolean;
  demoBusy: boolean;
  /**
   * True for the brief beat after the key is saved while the parent holds the
   * card on screen: the primary button shows its success check before the
   * panel swaps over to the live capture card.
   */
  justSaved?: boolean;
  onSave: (patch: Partial<AppSettings>) => Promise<AppSettings | null>;
  onTryDemo: () => void;
}

/**
 * One-screen onboarding shown only while no Sarvam API key is stored.
 * The key stays in local component state until the user saves; it is never logged.
 */
export function OnboardingCard({
  settings,
  saving,
  demoBusy,
  justSaved = false,
  onSave,
  onTryDemo,
}: OnboardingCardProps) {
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [noteLanguage, setNoteLanguage] = useState(settings.defaultNoteLanguage);
  const [audioHandling, setAudioHandling] = useState<AudioHandlingPreset>(() =>
    audioHandlingFromSettings(settings),
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [shaking, setShaking] = useState(false);
  const keyInputRef = useRef<HTMLInputElement>(null);
  const shakeTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current);
    },
    [],
  );

  const saved = justSaved;
  const busy = saving || submitting || demoBusy || saved;
  const saveBusy = saving || submitting || saved;
  const trimmedKey = apiKey.trim();
  const saveDisabled = busy || trimmedKey === '';

  /* transitions.dev error-state-shake: brief shake on invalid / failed save. */
  const triggerShake = (): void => {
    setShaking(true);
    if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current);
    shakeTimerRef.current = window.setTimeout(() => {
      shakeTimerRef.current = null;
      setShaking(false);
    }, 320);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    if (trimmedKey.length < 8) {
      setError(
        trimmedKey === ''
          ? 'Enter your Sarvam API key to continue.'
          : 'That key looks too short — paste your full Sarvam API key.',
      );
      triggerShake();
      keyInputRef.current?.focus();
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const audio = AUDIO_HANDLING_OPTIONS.find((option) => option.value === audioHandling) ?? AUDIO_HANDLING_OPTIONS[0];
      const transcriptMode: TranscriptMode = audio.transcriptMode;
      const next = await onSave({
        apiKey: trimmedKey,
        defaultNoteLanguage: noteLanguage,
        defaultInputLanguage: 'auto',
        defaultTranscriptMode: transcriptMode,
      });
      if (next) {
        setApiKey('');
        setShowKey(false);
        setError(null);
        toast.success('Sarvam ready — your key is saved locally', {
          id: 'sp-success|Sarvam ready',
          duration: 4200,
        });
      } else {
        setError('Could not save your key. Check your connection and try again.');
        triggerShake();
        keyInputRef.current?.focus();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const saveState = saved ? 'saved' : saveBusy ? 'saving' : 'ready';
  const saveLabel = saved ? 'Saved' : saveBusy ? 'Saving…' : 'Save & Ready';

  return (
    <form className="min-w-0" onSubmit={(event) => void handleSubmit(event)} noValidate>
      <Card
        className="min-w-0 gap-5 rounded-2xl border-[var(--border-default)] py-6 shadow-none"
        aria-label="Connect Sarvam"
      >
        <CardHeader className="gap-1.5 px-5">
          <div
            className="mb-2 flex size-10 items-center justify-center rounded-2xl bg-[var(--tile-cream)] text-[var(--tile-icon)]"
            aria-hidden="true"
          >
            <Key weight="duotone" className="size-5" />
          </div>
          <CardTitle className="font-serif text-[26px] leading-tight font-medium tracking-[-0.015em]">
            <TextReveal
              as="span"
              text="Connect Sarvam"
              split="word"
              stagger={0.07}
              delay={0.04}
              blur={8}
              yOffset="30%"
              spring={{ stiffness: 170, damping: 22 }}
              className="inline-block"
            />
          </CardTitle>
          <CardDescription className="text-[13px] leading-relaxed">
            Add your Sarvam API key to enable live transcription, translation and draft notes.
          </CardDescription>
        </CardHeader>

        <CardContent className="px-5">
          <FieldGroup className="gap-4">
            <Field data-invalid={error !== null}>
              <FieldLabel htmlFor="sp-onboarding-key">API key</FieldLabel>
              <InputGroup
                className={cn(
                  't-input sp-key-input h-11 rounded-xl border-[var(--border-default)] bg-[var(--surface-card)] has-[[data-slot=input-group-control]:focus-visible]:border-[var(--border-focus)]',
                  error !== null && 'is-error',
                  shaking && 'is-shaking',
                )}
              >
                <InputGroupInput
                  ref={keyInputRef}
                  id="sp-onboarding-key"
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    if (error !== null) setError(null);
                  }}
                  placeholder="sarvam_…"
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={busy}
                  aria-invalid={error !== null}
                  aria-describedby="sp-onboarding-key-help"
                  className="h-11 px-3.5 font-mono text-[13px] md:text-[13px]"
                />
                <InputGroupAddon align="inline-end" className="pr-1.5">
                  <InputGroupButton
                    size="icon-sm"
                    onClick={() => setShowKey((current) => !current)}
                    aria-label={showKey ? 'Hide API key' : 'Show API key'}
                    aria-pressed={showKey}
                    title={showKey ? 'Hide API key' : 'Show API key'}
                    disabled={busy}
                    className="rounded-full text-muted-foreground hover:text-foreground"
                  >
                    {/* transitions.dev icon-swap: Eye ↔ EyeSlash */}
                    <IconSwap
                      className="size-4 text-[15px]"
                      state={showKey ? 'b' : 'a'}
                      a={<Eye className="size-4" weight="regular" />}
                      b={<EyeSlash className="size-4" weight="regular" />}
                    />
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <FieldError>{error}</FieldError>
              <FieldDescription id="sp-onboarding-key-help" className="text-[12px] leading-snug">
                Stays in this browser — only sent to Sarvam AI when generating.
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="sp-onboarding-language">Default note language</FieldLabel>
              <Select value={noteLanguage} onValueChange={setNoteLanguage} disabled={busy}>
                <SelectTrigger
                  id="sp-onboarding-language"
                  className="h-11 w-full rounded-xl border-[var(--border-default)] bg-[var(--surface-card)] px-3.5 text-[13px]"
                >
                  <SelectValue placeholder="Select language" />
                </SelectTrigger>
                <SelectContent className="max-h-60 rounded-xl">
                  {LANGUAGE_OPTIONS.map((option) => (
                    <SelectItem key={option.code} value={option.code}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="sp-onboarding-audio">Default audio handling</FieldLabel>
              <Select
                value={audioHandling}
                onValueChange={(value) => setAudioHandling(value as AudioHandlingPreset)}
                disabled={busy}
              >
                <SelectTrigger
                  id="sp-onboarding-audio"
                  className="h-11 w-full rounded-xl border-[var(--border-default)] bg-[var(--surface-card)] px-3.5 text-[13px]"
                >
                  <SelectValue placeholder="Select audio handling" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  {AUDIO_HANDLING_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription className="text-[12px] leading-snug">You can override this per session.</FieldDescription>
            </Field>
          </FieldGroup>
        </CardContent>

        <CardFooter className="flex-col items-stretch gap-3 border-[var(--border-subtle)] bg-transparent px-5">
          {/* beUI Magnetic: the primary pill leans gently toward the cursor. */}
          <Magnetic strength={0.16} className="w-full">
            <Button
              type="submit"
              size="lg"
              className={cn('h-11 w-full', saved && 'disabled:opacity-100')}
              disabled={saveDisabled}
              aria-busy={saveBusy}
              title={trimmedKey === '' && !saved ? 'Paste your Sarvam API key first' : 'Save your key and start listening'}
            >
              {saved ? (
                /* transitions.dev success-check: pop + tilt + blur settle before the panel swaps. */
                <span className="t-success-check inline-flex items-center" data-state="in" aria-hidden="true">
                  <Check weight="bold" className="size-4" />
                </span>
              ) : (
                <ActionSwapBlurIcon value={saveState} className="size-4">
                  {saveBusy ? (
                    <Spinner className="size-4" />
                  ) : (
                    <Check weight="bold" className="size-4" />
                  )}
                </ActionSwapBlurIcon>
              )}
              <ActionSwapBlurText value={saveState}>{saveLabel}</ActionSwapBlurText>
            </Button>
          </Magnetic>

          <FieldSeparator className="my-0.5 [&>span]:bg-card [&>span]:text-[11px] [&>span]:tracking-wide [&>span]:uppercase">
            or
          </FieldSeparator>

          <Button
            type="button"
            variant="outline"
            size="lg"
            className="h-10 w-full"
            onClick={onTryDemo}
            disabled={busy}
            aria-busy={demoBusy}
            title="Seed a sample library and open a demo session in the workspace"
          >
            <ActionSwapBlurIcon value={demoBusy ? 'busy' : 'idle'} className="size-4">
              {demoBusy ? <Spinner className="size-4" /> : <Play className="size-4" weight="fill" />}
            </ActionSwapBlurIcon>
            <ActionSwapBlurText value={demoBusy ? 'busy' : 'idle'}>
              {demoBusy ? 'Preparing sample library…' : 'Try Demo Session'}
            </ActionSwapBlurText>
          </Button>

          <p className="text-center text-[11.5px] leading-relaxed text-muted-foreground">
            Your key stays on this device. You can change these later in Workspace → Settings.
          </p>
        </CardFooter>
      </Card>
    </form>
  );
}
