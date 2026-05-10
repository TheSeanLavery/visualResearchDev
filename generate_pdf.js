import { chromium } from '@playwright/test';
import path from 'path';

(async () => {
  console.log('Launching browser...');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const fileUrl = `file://${path.resolve('about.html')}`;
  console.log(`Navigating to ${fileUrl}...`);
  await page.goto(fileUrl, { waitUntil: 'networkidle' });
  console.log('Generating PDF...');
  await page.pdf({ 
      path: 'Technical_Deep_Dive.pdf', 
      format: 'A4', 
      printBackground: true,
      margin: { top: '20px', bottom: '20px', left: '20px', right: '20px' }
  });
  await browser.close();
  console.log('PDF generated successfully!');
})().catch(err => {
  console.error('Error generating PDF:', err);
  process.exit(1);
});
