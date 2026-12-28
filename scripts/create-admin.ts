// Creates the first administrator. Later accounts are added on the Settings page.
import { createInterface } from 'node:readline/promises';
import { readConfig, serverClient } from '../src/server/db.js';

const db = serverClient(readConfig());
const { count, error: lookup } = await db.from('staff').select('*', { count: 'exact', head: true }).eq('role', 'admin').eq('active', true);
if (lookup) throw new Error(`Could not read the staff table: ${lookup.message}`);
if (count) {
  console.log('There is already an administrator. Sign in and add staff on the Settings page.');
  process.exit(1);
}

const ask = createInterface({ input: process.stdin, output: process.stdout });
const fullName = (await ask.question('Full name: ')).trim();
const email = (await ask.question('Email: ')).trim();
const password = await ask.question('Password (10 characters or more): ');
ask.close();
if (!fullName || password.length < 10) {
  console.log('Enter a name, and a password of at least 10 characters.');
  process.exit(1);
}

const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
if (error) throw new Error(error.message);
const { error: failed } = await db.rpc('create_first_admin', { p_user: data.user.id, p_email: email, p_full_name: fullName });
if (failed) {
  await db.auth.admin.deleteUser(data.user.id);
  throw new Error(failed.message);
}
console.log(`Done. Sign in to the website as ${email}.`);
