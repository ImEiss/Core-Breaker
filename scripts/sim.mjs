// Runs the headless balance report. Vite compiles the TypeScript, so no extra tool is needed.
import { runnerImport } from 'vite';

const { module } = await runnerImport('./src/sim/report.ts', { configFile: false, logLevel: 'error' });
module.main();
