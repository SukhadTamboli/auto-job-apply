import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
export async function waitForUserConfirmation(promptText) {
    const rl = readline.createInterface({ input, output });
    try {
        const answer = await rl.question(`\n[USER ACTION REQUIRED] ${promptText}\n> `);
        return answer.trim();
    }
    finally {
        rl.close();
    }
}
export async function humanDelay(minMs = 600, maxMs = 1400) {
    const ms = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
    await new Promise((resolve) => setTimeout(resolve, ms));
}
