import { loadEnv } from '../env.js';
import { connect, migratePostgres } from '../db/index.js';

const db = connect(loadEnv(), 2);
const applied = await migratePostgres(db);
console.log(applied.length ? `Aplicadas: ${applied.join(', ')}` : 'Banco já está atualizado.');
await db.close();
process.exit(0);
