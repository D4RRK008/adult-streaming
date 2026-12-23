const { run } = require('./db');
const name = process.argv[2];
if (!name) { console.error('Usage: npm run make-admin -- <username>'); process.exit(1); }
const ok = run('UPDATE users SET admin=1 WHERE name=?', name).changes;
console.log(ok ? `${name} is now an admin.` : `No user named ${name}. Sign up first.`);
process.exit(ok ? 0 : 1);
