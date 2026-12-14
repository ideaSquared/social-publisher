export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

function serialise(value: unknown): unknown {
  if (value instanceof Error)
    return { name: value.name, message: value.message, stack: value.stack };
  if (value instanceof Date) return value.toISOString();
  return value;
}

/** One JSON object per log line. Cloudflare's log viewer indexes the fields. */
export function createLogger(service: string): Logger {
  const write = (level: 'info' | 'warn' | 'error', message: string, fields: LogFields = {}) => {
    const entry: Record<string, unknown> = { level, service, message };
    for (const [key, value] of Object.entries(fields)) entry[key] = serialise(value);
    console[level](JSON.stringify(entry));
  };
  return {
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
  };
}

export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
