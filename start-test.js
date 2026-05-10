import { spawn } from 'child_process';
import net from 'net';

function getFreePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function main() {
  const port = await getFreePort();
  console.log(`[TEST RUNNER] Found free port for testing: ${port}`);
  
  process.env.VITE_PORT = port.toString();
  process.env.PLAYWRIGHT_TEST_BASE_URL = `http://localhost:${port}`;
  
  const testProcess = spawn('npx', ['playwright', 'test'], { stdio: 'inherit' });
  testProcess.on('close', (code) => {
    process.exit(code);
  });
}

main();
