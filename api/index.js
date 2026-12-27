import { neon } from '@neondatabase/serverless';
import { createApp } from '../lib/app.js';
import { serve } from '../lib/http.js';

const sql = neon(process.env.DATABASE_URL);
const handle = createApp((text, params) => sql.query(text, params));
export default (req, res) => serve(handle, req, res);
