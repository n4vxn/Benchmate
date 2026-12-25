import {
  CaretDown,
  Check,
  Cpu,
  Notebook,
  Sparkle,
  TextAa,
  Timer,
  Translate,
  Waveform,
  type Icon,
} from '@phosphor-icons/react';
import { ToolChips, type ToolChipItem } from '@/components/beautiful';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LANGUAGE_OPTIONS, languageLabel, type AppSettings } from '../../shared/settings';
import type { TranscriptMode } from '../../shared/types';
import { audioPillLabel } from '../lib';

interface LiveControlsProps {
  settings: AppSettings;
  onAudioMode: (mode: TranscriptMode) => void;
  onNoteLanguage: (code: string) => void;
}

const AUDIO_MENU: ReadonlyArray<{ value: TranscriptMode; label: string; icon: Icon }> = [
  { value: 'codemix', label: 'Auto (Code-mix)', icon: Waveform },
  { value: 'translate', label: 'English (Translate)', icon: Translate },
  { value: 'translit', label: 'Roman (Translit)', icon: TextAa },
];

/**
 * Compact default controls in the live bar: audio handling and note language.
 * Both update persisted settings and, when a capture is attached, the active session.
 */
export function LiveControls({ settings, onAudioMode, onNoteLanguage }: LiveControlsProps) {
  const audioLabel = audioPillLabel(settings);
  const notesLabel = `Notes: ${languageLabel(settings.defaultNoteLanguage)}`;
  const audioPreset: TranscriptMode =
    settings.defaultInputLanguage === 'auto' &&
    (settings.defaultTranscriptMode === 'translate' || settings.defaultTranscriptMode === 'translit')
      ? settings.defaultTranscriptMode
      : 'codemix';
  const liveKey = settings.apiKey.trim() !== '';

  /* Beautiful-UI ToolChips: compact summary of the active engine pipeline. */
  const chips: ToolChipItem[] = [
    {
      id: 'transcription',
      label: settings.liveAppend ? 'Rolling transcription' : 'Batch transcription',
      icon: <Waveform size={12} weight="duotone" aria-hidden="true" />,
      state: settings.liveAppend ? 'active' : 'idle',
    },
    {
      id: 'auto-draft',
      label: settings.pauseThreshold === 'manual' ? 'Manual draft' : `Auto-draft ${settings.pauseThreshold}s`,
      icon: <Timer size={12} weight="duotone" aria-hidden="true" />,
      state: 'idle',
    },
    {
      id: 'engine',
      label: liveKey ? 'Sarvam live' : 'Local mock',
      icon: liveKey ? (
        <Sparkle size={12} weight="duotone" aria-hidden="true" />
      ) : (
        <Cpu size={12} weight="duotone" aria-hidden="true" />
      ),
      state: liveKey ? 'active' : 'idle',
    },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="group" aria-label="Default audio and note options">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 max-w-full min-w-0 rounded-full border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-[12px] hover:border-[var(--border-strong)]"
              title="Default audio handling"
            >
              <Waveform weight="duotone" className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="truncate">{audioLabel}</span>
              <CaretDown weight="bold" className="size-3 text-muted-foreground" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" collisionPadding={8} className="w-auto min-w-52 rounded-xl">
            <DropdownMenuLabel>Audio handling</DropdownMenuLabel>
            {AUDIO_MENU.map((item) => {
              const MenuIcon = item.icon;
              const selected = audioPreset === item.value;
              return (
                <DropdownMenuItem
                  key={item.value}
                  className="whitespace-nowrap"
                  onSelect={() => {
                    if (!selected) onAudioMode(item.value);
                  }}
                >
                  <MenuIcon weight="duotone" aria-hidden="true" />
                  <span className="flex-1">{item.label}</span>
                  {selected ? <Check weight="bold" aria-hidden="true" /> : null}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 max-w-full min-w-0 rounded-full border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-[12px] hover:border-[var(--border-strong)]"
              title="Default note language"
            >
              <Notebook weight="duotone" className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="truncate">{notesLabel}</span>
              <CaretDown weight="bold" className="size-3 text-muted-foreground" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" collisionPadding={8} className="w-auto min-w-44 rounded-xl">
            <DropdownMenuLabel>Note language</DropdownMenuLabel>
            {LANGUAGE_OPTIONS.map((option) => {
              const selected = settings.defaultNoteLanguage === option.code;
              return (
                <DropdownMenuItem
                  key={option.code}
                  className="whitespace-nowrap"
                  onSelect={() => {
                    if (!selected) onNoteLanguage(option.code);
                  }}
                >
                  <span className="flex-1">{option.label}</span>
                  {selected ? <Check weight="bold" aria-hidden="true" /> : null}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <ToolChips items={chips} className="min-w-0" />
    </div>
  );
}
