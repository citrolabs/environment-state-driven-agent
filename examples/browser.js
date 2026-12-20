import { openai, runBrowser } from 'environment-state-driven-agent';

const result = await runBrowser({
  goal: 'Read the page heading and report it.',
  url: 'https://example.com',
  model: openai({ apiKey: process.env.OPENAI_API_KEY }),
  rounds: 20,
});
console.log(result.status, result.message);
