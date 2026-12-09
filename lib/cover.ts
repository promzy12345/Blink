import type { CoverTheme } from '@shared/protocol';

/**
 * Decoy lines for cover chats. Each real message is shown as one of these until the owner enters
 * their code. The pick depends only on the chat, the message's position and whether it answers the
 * other person, so the fake conversation looks the same every time and on every device.
 *
 * Pool sizes must not be multiples of 7 (see coverLine) so every line gets used before any repeats.
 */
const LINES: Record<CoverTheme, { open: string[]; reply: string[] }> = {
  school: {
    open: [
      'Have you started the GST assignment?',
      'The lecturer moved the test to Thursday',
      "School is fine, I'm looking forward to going back 😄",
      'Hostel fee is due before the end of the month',
      'Did you get the handout for MTH 102?',
      'Please send me the past questions when you can',
      'What time is the tutorial tomorrow?',
      'Our group presentation is next week Monday',
      'Have they posted the results on the portal?',
      'I need to photocopy the lecture notes',
      'Is there class tomorrow or is it still a holiday?',
      'The HOD said registration closes on Friday',
      "I'll be in the library after lunch",
      'Did you understand the last topic in chemistry?',
      "My course form still needs the adviser's signature",
      'We have practicals at the lab by 10am',
      'Who is the course rep this semester?',
      "I'm reading for the exam, it's not easy at all 😩",
      'The timetable for second semester is out',
      'Remind me to submit the assignment before 12',
      'Are you coming for the departmental week?',
      'Abeg, which page did he stop at in the textbook?',
      "Let's read together this weekend",
      'The lecture hall was full today',
    ],
    reply: [
      "Okay, I'll check",
      "Not yet, I'll start tonight",
      'Yes, I saw it on the group chat',
      'Alright, thanks 🙏',
      "I'll send it when I get home",
      'No wahala',
      "That's true",
      "I don't know o, let me ask the course rep",
      'Okay, see you there',
      'Yes, by 8am',
      'Lol 😂',
      "I've paid mine already",
      'Make we meet at the library',
      'Thank you, I appreciate',
      'Same here',
      'Okay, noted 👍',
    ],
  },
  business: {
    open: [
      'The goods will arrive tomorrow morning',
      'He said he will sell the goods by Friday',
      'How much is one carton now?',
      'Customer said he will pay the balance next week',
      'Please send me the invoice',
      'The supplier increased the price again',
      "I'm at the market now, it's very busy",
      'Do you still have the blue ones in stock?',
      'Delivery to Ikeja will be ₦3,500',
      'We sold out the last batch 🙌',
      'Let me know when the new stock comes in',
      "I'll pass by the shop in the evening",
      'The driver is stuck in traffic at Ojota',
      'Can you reduce the price small?',
      'Please confirm the quantity before I pay',
      'The shop will open late tomorrow',
      'I need 20 pieces for a customer',
      'Send me pictures of the new design',
      'Market was slow today',
      'The receipt is in the black file',
      'Did the waybill arrive?',
      'We should restock before the festive season',
      'My customer wants it in another colour',
      "Let's do the stock count on Saturday",
    ],
    reply: [
      'Okay, noted',
      "I'll call you when it arrives",
      "That's the last price",
      'Alright, send the account details',
      'Yes, we still have some',
      "No problem, I'll arrange it",
      'Thank you, well done 👍',
      "I'll check the store",
      'Okay, tomorrow then',
      'Let me confirm and get back to you',
      "It's fine",
      "Sure, I'll send them now",
      "Okay, I'll tell him",
      'Received, thank you 🙏',
      'Not yet, maybe tomorrow',
      'Deal 🤝',
    ],
  },
  work: {
    open: [
      'The meeting has been moved to 10am',
      'Please send the report before close of business',
      'Did you see the email from HR?',
      "I'm working from home today",
      'Can we have a quick call after lunch?',
      'The client approved the proposal 🎉',
      'Please update the spreadsheet when you can',
      'Who is handling the presentation tomorrow?',
      'Network is bad in the office today',
      "I've shared the document on the drive",
      "Let's review the numbers before Friday",
      'My manager wants the draft by tomorrow',
      'Is the training still on for Wednesday?',
      "I'll be a bit late, there's traffic on Third Mainland",
      'Remember to fill the leave form',
      'The printer on our floor is not working again',
      'Please check the minutes of the last meeting',
      'We need to submit the timesheet today',
      'The new intern resumes on Monday',
      'Can you send me the template?',
      'Payroll will be processed next week',
      "I'm in a meeting, I'll call you back",
      'Please remind the team about the deadline',
      'The audit team is coming on Thursday',
    ],
    reply: [
      'Noted, thank you',
      "Okay, I'll send it shortly",
      'Yes, I saw it',
      'Alright, 2pm works',
      'Will do 👍',
      "I'm on it",
      'Thanks for the update',
      'Okay, no problem',
      "I'll check and revert",
      'Sure',
      'Done ✅',
      'Let me confirm with the team',
      'Okay, talk later',
      'Great news!',
      "I'll join the call",
      'Fine by me',
    ],
  },
  family: {
    open: [
      'Mummy said we should come on Sunday',
      'Have you eaten?',
      'Please call grandma, she has been asking about you',
      "I'll buy the foodstuff on my way back",
      'Light has been on since morning 😄',
      'What should I cook tonight?',
      'The children are doing their homework',
      'Did you remember to pay for DSTV?',
      "Aunty's wedding is next month",
      "I'm at the salon, I'll be home by 6",
      'Please buy bread on your way',
      'Daddy said he will call you later',
      'We need to fix the generator',
      'How was your day?',
      "Don't forget to lock the gate",
      'The family meeting is on Saturday',
      'I sent the pictures to the family group',
      'Rice and stew is in the fridge',
      'The water tank is almost empty',
      'Tell your brother I said hello',
      "I'm on my way home",
      "Remember tomorrow is Kemi's birthday 🎂",
      'The rain is heavy here',
      "Let's visit them during the holiday",
    ],
    reply: [
      'Okay ma',
      "Yes, I'll call her",
      "Alright, I'll be there",
      "Not yet, I'll eat soon",
      'Thank God 🙏',
      "Okay, I'll buy it",
      'Love you too ❤️',
      'Good night, sleep well',
      "I've paid it",
      'Okay, take care',
      "That's nice",
      'Haha 😂',
      "I'll remind him",
      'Safe trip',
      'Okay, no problem',
      'See you soon',
    ],
  },
};

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** The same for both people in a chat and from the very first message. */
export function pairKey(a: string, b: string) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export function coverLine(theme: CoverTheme, pair: string, seq: number, reply: boolean): string {
  const pool = reply ? LINES[theme].reply : LINES[theme].open;
  const start = hash(`${pair}:${theme}:${reply ? 'r' : 'o'}`);
  return pool[(start + seq * 7) % pool.length]!;
}

/** A few lines to preview what a theme looks like. */
export function sampleLines(theme: CoverTheme): [string, string, string] {
  const t = LINES[theme];
  return [t.open[0]!, t.reply[0]!, t.open[2]!];
}
