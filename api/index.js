import { neon } from '@neondatabase/serverless';
import { createApp } from '../lib/app.js';
import { serve } from '../lib/http.js';
import { deepseek } from '../lib/deepseek.js';

const sql = neon(process.env.DATABASE_URL);
const handle = createApp((text, params) => sql.query(text, params), { ai: deepseek(process.env.DEEPSEEK_API_KEY), stripe: !!process.env.STRIPE_WEBHOOK_SECRET });
export default (req, res) => serve(handle, req, res);
