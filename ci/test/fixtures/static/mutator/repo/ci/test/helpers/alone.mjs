import fs from 'node:fs';

export async function alone(fn) {
  fs.mkdirSync('.one-test-file');
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return await fn();
  } finally {
    fs.rmdirSync('.one-test-file');
  }
}
