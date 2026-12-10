import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

const dbFileName = process.env.DB_FILE_NAME || "db.sqlite";

export default defineConfig({
  out: './drizzle',
  schema: './src/core/database/schema.ts',
  dialect: 'sqlite',
  dbCredentials: {
    url: dbFileName,
  },
});
