import { createApp } from './app.js';
import { readConfig } from './db.js';

const port = Number(process.env.PORT ?? 3000);
createApp(readConfig()).listen(port, () => {
  console.log(`Library attendance is running at http://localhost:${port}`);
});
