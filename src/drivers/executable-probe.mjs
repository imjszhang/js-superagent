import { execFile } from 'node:child_process';

/** Metadata probes never receive work. Aborting execFile can reject before close. */
export async function execFileProbe(executable, args, options) {
  let child;
  const output = new Promise((resolve, reject) => {
    child = execFile(executable, args, { ...options, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      if (error) reject(error); else resolve({ stdout, stderr });
    });
  });
  const closed = child ? new Promise(resolve => child.once('close', resolve)) : Promise.resolve();
  try { return await output; }
  finally { await closed; }
}
