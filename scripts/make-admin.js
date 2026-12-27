// Gives an existing account admin rights: npm run make-admin -- <username>
// Only possible from here: the app itself never grants admin rights.
import { neon } from '@neondatabase/serverless';
const sql = neon(process.env.DATABASE_URL);
const rows = await sql.query('update users set is_admin=true where username=$1 returning username', [process.argv[2]?.toLowerCase() ?? '']);
console.log(rows.length ? `${rows[0].username} is now an admin` : 'No such user');
process.exitCode = rows.length ? 0 : 1;
