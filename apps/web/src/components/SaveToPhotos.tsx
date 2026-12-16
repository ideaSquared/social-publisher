import { useRef, useState } from 'react';

export interface ShareableFile {
  readonly url: string;
  readonly name: string;
  readonly type: string;
}

/**
 * Whether this browser can hand files to the system share sheet (iPhone and iPad Safari, Android
 * Chrome). On an iPhone that sheet is the only way a web page can put a video or an image in
 * Photos: a download link saves to Files.
 */
export function canShareFiles(type: string): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') return false;
  try {
    return navigator.canShare({ files: [new File([], `probe.${type.split('/')[1]}`, { type })] });
  } catch {
    return false;
  }
}

type State = 'idle' | 'loading' | 'ready' | 'failed';

/**
 * "Save to Photos": opens the share sheet with the files, where "Save Video" or "Save Image" puts
 * them in Photos. Shown only where files can be shared. The files are fetched first; when that
 * takes long enough for Safari to stop counting the tap, sharing is refused, so the button then
 * says "Tap again to save" and the second tap shares the files already fetched.
 */
export function SaveToPhotos({
  files,
  label,
}: {
  readonly files: readonly ShareableFile[];
  readonly label: string;
}) {
  const [state, setState] = useState<State>('idle');
  const fetched = useRef<File[] | null>(null);
  const first = files[0];
  if (first === undefined || !canShareFiles(first.type)) return null;

  async function share(list: File[]): Promise<void> {
    try {
      await navigator.share({ files: list });
      setState('idle');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') setState('idle');
      else if (error instanceof DOMException && error.name === 'NotAllowedError') setState('ready');
      else setState('failed');
    }
  }

  async function onClick(): Promise<void> {
    if (fetched.current !== null) {
      await share(fetched.current);
      return;
    }
    setState('loading');
    try {
      fetched.current = await Promise.all(
        files.map(async (file) => {
          const response = await fetch(file.url);
          if (!response.ok) throw new Error(`Status ${response.status}`);
          return new File([await response.blob()], file.name, { type: file.type });
        }),
      );
    } catch {
      setState('failed');
      return;
    }
    await share(fetched.current);
  }

  return (
    <>
      <button
        type="button"
        className="button"
        disabled={state === 'loading'}
        onClick={() => void onClick()}
      >
        {state === 'loading'
          ? 'Getting it ready…'
          : state === 'ready'
            ? 'Tap again to save'
            : label}
      </button>
      {state === 'failed' && (
        <span className="form-error" role="alert">
          Could not open Save to Photos. Use the download instead.
        </span>
      )}
    </>
  );
}
