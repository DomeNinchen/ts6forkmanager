// What the bot says, in German and English. A linked user gets the language of their manager
// account, anyone else the language of their Telegram app (German for "de*", English otherwise).

export type TelegramLang = 'de' | 'en';

const TEXTS = {
  en: {
    notLinked: 'This Telegram account is not linked to a TS6 Manager account.\n\nTo link it: open TS6 Manager, go to Settings -> Account -> Telegram, create a code and send it here as /start CODE.',
    linked: (user: string) => `Linked to the TS6 Manager account "${user}". Send /help to see what I can do.`,
    linkFailed: 'This code is wrong or no longer valid. Create a new one in TS6 Manager (Settings -> Account -> Telegram).',
    linkLimited: 'Too many wrong codes. Try again in 15 minutes.',
    alreadyLinkedOther: 'This Telegram account is already linked to another TS6 Manager account. Send /unlink first.',
    greeting: (user: string) => `Hello! This chat is linked to the TS6 Manager account "${user}". Send /help to see what I can do.`,
    noPermission: 'Your TS6 Manager role may not use the Telegram bot. Ask an admin.',
    disabled: 'Your TS6 Manager account is disabled.',
    unlinked: 'Done: this Telegram account is no longer linked. You can link it again with a new code.',
    unknownCommand: 'I do not know that command. Send /help to see what I can do.',
    help: 'Commands:\n/help - this list\n/unlink - remove the link between this Telegram account and TS6 Manager\n\nMore functions (online list, move, kick, server groups, messages) follow in a later version.',
  },
  de: {
    notLinked: 'Dieses Telegram-Konto ist mit keinem TS6-Manager-Konto verknüpft.\n\nSo verknüpfst du es: TS6 Manager öffnen, Einstellungen -> Konto -> Telegram, Code erzeugen und hier als /start CODE senden.',
    linked: (user: string) => `Verknüpft mit dem TS6-Manager-Konto "${user}". Mit /help siehst du, was ich kann.`,
    linkFailed: 'Dieser Code ist falsch oder nicht mehr gültig. Erzeuge im TS6 Manager einen neuen (Einstellungen -> Konto -> Telegram).',
    linkLimited: 'Zu viele falsche Codes. Versuche es in 15 Minuten wieder.',
    alreadyLinkedOther: 'Dieses Telegram-Konto ist schon mit einem anderen TS6-Manager-Konto verknüpft. Sende zuerst /unlink.',
    greeting: (user: string) => `Hallo! Dieser Chat ist mit dem TS6-Manager-Konto "${user}" verknüpft. Mit /help siehst du, was ich kann.`,
    noPermission: 'Deine TS6-Manager-Rolle darf den Telegram-Bot nicht nutzen. Frag einen Admin.',
    disabled: 'Dein TS6-Manager-Konto ist deaktiviert.',
    unlinked: 'Erledigt: Dieses Telegram-Konto ist nicht mehr verknüpft. Mit einem neuen Code kannst du es wieder verknüpfen.',
    unknownCommand: 'Diesen Befehl kenne ich nicht. Mit /help siehst du, was ich kann.',
    help: 'Befehle:\n/help - diese Liste\n/unlink - Verknüpfung zwischen diesem Telegram-Konto und dem TS6 Manager lösen\n\nWeitere Funktionen (Online-Liste, verschieben, kicken, Servergruppen, Nachrichten) folgen in einer späteren Version.',
  },
};

export type TelegramTexts = (typeof TEXTS)['en'];

export function textsFor(lang: TelegramLang): TelegramTexts {
  return TEXTS[lang] as TelegramTexts;
}

export function langOf(managerLanguage: string | null | undefined, telegramLanguage: string | undefined): TelegramLang {
  const pick = managerLanguage ?? telegramLanguage ?? '';
  return pick.toLowerCase().startsWith('de') ? 'de' : 'en';
}

/** The command menu Telegram shows (setMyCommands), per language. */
export const COMMAND_MENU: Record<TelegramLang, Array<{ command: string; description: string }>> = {
  en: [{ command: 'help', description: 'What the bot can do' }, { command: 'unlink', description: 'Unlink this Telegram account' }],
  de: [{ command: 'help', description: 'Was der Bot kann' }, { command: 'unlink', description: 'Verknüpfung lösen' }],
};
