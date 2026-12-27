// Languages the AI may be asked to answer in, besides English. Anything else sent by a browser is ignored.
const NAMES = { fr: 'French', ru: 'Russian' };
export const answerIn = (lang) => (typeof lang === 'string' && Object.hasOwn(NAMES, lang) ? NAMES[lang] : null);
