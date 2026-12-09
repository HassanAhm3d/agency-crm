import { createWorker } from './agents/worker.js';
import { buildApp } from './app.js';
import { config } from './config.js';
import { assertProtected, closePools } from './db.js';
import { createPictures } from './pictures/job.js';
import { createPreviews } from './connectors/job.js';
import { createReviews } from './review/daily.js';
import { loadPasswordList } from './passwords.js';

void [config.pictures, config.publicUrl, config.ai.models, config.ai.capPerDealership, config.ai.capTotal, config.mail.smtp]; // fail at start, not on the first request
await assertProtected();
loadPasswordList(); // the common-password list must be present
const server = buildApp().listen(config.port, config.host, () => console.log(`crm on http://${config.host}:${config.port}`));
const worker = createWorker();
worker.start();
const reviews = createReviews();
reviews.start();
const pictures = createPictures();
pictures.start();
const previews = createPreviews();
previews.start();
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => {
  const put_back = Promise.all([worker.stop(), reviews.stop(), pictures.stop(), previews.stop()]);
  server.close(() => void put_back.then(closePools).then(() => process.exit(0)));
});
