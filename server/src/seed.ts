import 'dotenv/config';
import { createDb } from './db.js';
import { insertProblem } from './repo.js';
import { allFixtureProblems } from './fixtures.js';
import { logger } from './logger.js';

const db = createDb();
for (const p of allFixtureProblems) {
  const saved = insertProblem(db, p);
  logger.info(`seeded problem #${saved.id}: ${saved.title}`);
}
db.close();
