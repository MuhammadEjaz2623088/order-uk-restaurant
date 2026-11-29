/**
 * MongoDB connection lifecycle.
 *
 * Mongoose buffers commands when disconnected, so a failed connection would
 * otherwise surface as a 10s hang on the first request instead of a clear
 * startup error. `bufferCommands: false` turns that into an immediate throw.
 */
import mongoose from 'mongoose';

const IS_SERVERLESS = process.env.NODE_ENV === 'production';
/* In serverless (Vercel/Lambda) the function has a hard execution budget
   (10s by default), so a long retry chain would just burn the whole budget
   and time out. Fail fast there; retry properly on a long-lived server. */
const RETRY_ATTEMPTS = IS_SERVERLESS ? 1 : 5;
const RETRY_DELAY_MS = 3000;

let attempts = 0;

/** Mongoose emits this instead of throwing when strict buffering is off. */
mongoose.connection.on('error', (err) => {
  console.error(`[db] connection error: ${err.message}`);
});

const connectDB = async () => {
  /* MONGO_URI is the project's own name for this. MONGODB_URI is the more
  common spelling people reach for first, so accept it as a fallback rather
  than failing boot on a variable that is plainly set. */
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;

  if (!uri) {
    throw new Error('MONGO_URI is not defined — copy .env.example to .env and fill it in');
  }

  mongoose.set('strictQuery', true);
  mongoose.set('bufferCommands', false);

  try {
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10000,
      socketTimeoutMS: 45000,
    });

    console.log(`[db] connected to ${conn.connection.host}/${conn.connection.name}`);
    return conn;
  } catch (err) {
    attempts += 1;

    if (attempts >= RETRY_ATTEMPTS) {
      console.error(`[db] giving up after ${attempts} attempts: ${err.message}`);
      throw err;
    }

    const wait = RETRY_DELAY_MS * attempts;
    console.error(`[db] attempt ${attempts}/${RETRY_ATTEMPTS} failed (${err.message}) — retrying in ${wait}ms`);
    await new Promise((resolve) => setTimeout(resolve, wait));
    return connectDB();
  }
};

const disconnectDB = async () => {
  await mongoose.connection.close();
  console.log('[db] connection closed');
};

export { connectDB, disconnectDB };
export default connectDB;
