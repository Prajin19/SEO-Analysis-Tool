import { run } from './run.js';

// Sets the exit code instead of exiting, so everything printed is written out first.
process.exitCode = await run(process.env, (line) => console.log(line));
