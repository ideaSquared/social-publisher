import { parseArgs } from 'node:util';
import { z } from 'zod';
import { loadDatabaseEnv } from '@sp/config';
import { createDatabase } from '@sp/database';
import { SetupError, createOwner, seedInitialStructure, setPassword } from './setup.js';

const USAGE = `Usage:
  node cli.cjs setup --email <email> --name <name>
      Creates the ideaSquared organisation, its four workspaces, and an owner account.
  node cli.cjs set-password --email <email>
      Sets a new password for an account and signs it out everywhere.

The password is read from the ADMIN_PASSWORD environment variable if set.
Otherwise it is asked for, and is not shown while you type.`;

/** Reads one line from the terminal without echoing it. */
function promptHidden(question: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    throw new SetupError('No terminal to ask for the password. Set ADMIN_PASSWORD instead.');
  }
  return new Promise((resolve, reject) => {
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const finish = (): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdout.write('\n');
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          finish();
          resolve(value);
          return;
        }
        if (char === '\u0003') {
          finish();
          reject(new SetupError('Cancelled.'));
          return;
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
    };
    stdin.on('data', onData);
  });
}

async function readPassword(): Promise<string> {
  const fromEnv = process.env['ADMIN_PASSWORD'];
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  const first = await promptHidden('Password: ');
  const second = await promptHidden('Password again: ');
  if (first !== second) throw new SetupError('The two passwords did not match.');
  return first;
}

function requireEmail(value: string | undefined): string {
  const parsed = z.email().safeParse(value?.trim().toLowerCase());
  if (!parsed.success) throw new SetupError('Give a valid address with --email.');
  return parsed.data;
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { email: { type: 'string' }, name: { type: 'string' } },
  });
  const command = positionals[0];
  if (command !== 'setup' && command !== 'set-password') {
    throw new SetupError(USAGE);
  }

  const email = requireEmail(values.email);
  const name = values.name?.trim();
  if (command === 'setup' && (name === undefined || name === '')) {
    throw new SetupError('Give your name with --name.');
  }
  const password = await readPassword();

  const database = createDatabase(loadDatabaseEnv().DATABASE_URL);
  try {
    if (command === 'setup') {
      const seed = await seedInitialStructure(database.db);
      const created = seed.createdWorkspaces;
      console.log(
        created.length === 0
          ? 'The organisation and workspaces already existed.'
          : `Created workspaces: ${created.join(', ')}.`,
      );
      await createOwner(database.db, seed.organisationId, { email, name: name ?? '', password });
      console.log(`Created the owner account ${email}. You can now sign in.`);
    } else {
      await setPassword(database.db, email, password);
      console.log(`Password changed for ${email}. Existing sessions were signed out.`);
    }
  } finally {
    await database.close();
  }
}

main().catch((error: unknown) => {
  // SetupError messages are written for the person running the command.
  console.error(error instanceof SetupError ? error.message : error);
  process.exitCode = 1;
});
