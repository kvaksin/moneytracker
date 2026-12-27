// Creates an account, or resets its password: npm run set-password -- <username>
// The password is read from standard input so it stays out of files and process lists.
import { neon } from '@neondatabase/serverless';
import { createInterface } from 'node:readline/promises';
import { hashPassword } from '../lib/auth.js';
import { createUser } from '../lib/app.js';
const username = process.argv[2]?.toLowerCase();
if (!username) { console.error('Usage: npm run set-password -- <username>'); process.exit(1); }
const rl = createInterface({ input: process.stdin, output: process.stderr });
const password = await rl.question('New password: ');
rl.close();
if (password.length < 8) { console.error('Use at least 8 characters'); process.exit(1); }
const sql = neon(process.env.DATABASE_URL);
const q = (t, p) => sql.query(t, p);
if (await createUser(q, username, password)) console.log(`Created ${username}`);
else {
  const [u] = await q('update users set password_hash=$2 where username=$1 returning id', [username, await hashPassword(password)]);
  await q('delete from sessions where user_id=$1', [u.id]);
  console.log(`Password changed for ${username}`);
}
