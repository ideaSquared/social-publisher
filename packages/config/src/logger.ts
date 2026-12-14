export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

type Level = 'info' | 'warn' | 'error';

function serialiseError(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  return value;
}

/** Minimal structured logger: one JSON object per line on stdout or stderr. */
export function createLogger(service: string): Logger {
  const write = (level: Level, message: string, fields: LogFields = {}): void => {
    const entry: Record<string, unknown> = {
      time: new Date().toISOString(),
      level,
      service,
      message,
    };
    for (const [key, value] of Object.entries(fields)) {
      entry[key] = serialiseError(value);
    }
    const line = `${JSON.stringify(entry)}\n`;
    (level === 'error' ? process.stderr : process.stdout).write(line);
  };
  return {
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
  };
}
