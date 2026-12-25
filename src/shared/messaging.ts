import type {
  BackgroundCommand,
  CommandResult,
  OffscreenCommand,
  OffscreenCommandData,
  OffscreenCommandResponse,
  RuntimeMessage,
} from './types';

/** Typed wrappers around the untyped chrome.runtime.sendMessage API. */

export function sendBackgroundCommand<T>(command: BackgroundCommand): Promise<CommandResult<T>> {
  return chrome.runtime.sendMessage(command as RuntimeMessage) as Promise<CommandResult<T>>;
}

/**
 * Send a command to the offscreen document. Resolves with the command payload or
 * throws a descriptive Error when no receiver exists / the command failed.
 */
export async function requestOffscreen<T extends OffscreenCommandData = OffscreenCommandData>(
  command: OffscreenCommand,
): Promise<T> {
  let response: OffscreenCommandResponse | undefined;
  try {
    response = (await chrome.runtime.sendMessage(command as RuntimeMessage)) as
      | OffscreenCommandResponse
      | undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Offscreen document unreachable: ${message}`);
  }
  if (!response || typeof response !== 'object') {
    throw new Error('Offscreen document did not respond');
  }
  if (!response.ok) {
    throw new Error(response.error || 'Offscreen command failed');
  }
  return response.data as T;
}

export function isBackgroundCommand(message: unknown): message is BackgroundCommand {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { target?: unknown }).target === 'background' &&
    typeof (message as { type?: unknown }).type === 'string'
  );
}

export function isOffscreenCommand(message: unknown): message is OffscreenCommand {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { target?: unknown }).target === 'offscreen' &&
    typeof (message as { command?: unknown }).command === 'string'
  );
}

export function isYouTubeEventMessage(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { target?: unknown }).target === 'background' &&
    (message as { source?: unknown }).source === 'youtube' &&
    typeof (message as { event?: unknown }).event === 'object'
  );
}

export function isOffscreenEventMessage(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    (message as { target?: unknown }).target === 'background' &&
    (message as { source?: unknown }).source === 'offscreen' &&
    typeof (message as { event?: unknown }).event === 'object'
  );
}

/** chrome.runtime.sendMessage rejects with "Could not establish connection" when no listener exists. */
export function isNoReceiverError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Receiving end does not exist|Could not establish connection/i.test(message);
}
