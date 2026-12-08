import { getDatabase } from '@netlify/database';
import { getStore } from '@netlify/blobs';
import { PostgresStore } from '../postgres.mjs';
import { NetlifyFileStore } from '../blob-store.mjs';
import { handleNetlifyRequest } from '../handler.mjs';

let database;
export default async (request, context) => {
  try {
    database ||= new PostgresStore(getDatabase().pool);
    const productionFiles = getStore({ name: 'newtree-files', consistency: 'strong' });
    const preview = process.env.CONTEXT && process.env.CONTEXT !== 'production';
    const files = preview ? getStore({ name: `newtree-preview-${process.env.DEPLOY_ID}`, consistency: 'strong' }) : productionFiles;
    const env = {
      DB: database,
      BUCKET: new NetlifyFileStore(files, preview ? productionFiles : null),
      STAFF_SETUP_SECRET: process.env.NEWTREE_SETUP_KEY,
    };
    return await handleNetlifyRequest(request, context, env);
  } catch {
    console.error('NewTree: Netlify database or file storage unavailable');
    return Response.json({ error: '网站资料服务尚未就绪，请联系管理员检查部署配置。' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
  }
};
export const config = { path: '/api/*' };
