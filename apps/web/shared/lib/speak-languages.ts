// The languages Speak can hold a conversation in: the words that answer an
// approval card, and the short lines the app (not the agent) speaks aloud.

export type SpeakLanguage = {
  code: string;
  /** English name. */
  name: string;
  /** The language's own name, for the settings picker. */
  label: string;
  /** Written without spaces (Japanese): answers match on the run of characters. */
  spaceless?: boolean;
  /**
   * Words that answer an approval card, in normalizeSpoken form. Approve is
   * deliberately narrow: a word that also opens ordinary sentences must not
   * approve something consequential, which is why an unaccented "si" (Spanish
   * and Italian "if") is not a yes. Negation particles sit in decline so
   * "pas d'accord" carries a yes and a no, which is never an answer.
   */
  approve: string[];
  decline: string[];
  /** Follows the action being approved. */
  approvalAsk: string;
  /** Precedes a question's choices. */
  optionsLead: string;
  /** Covers a tool call. */
  oneMoment: string;
};

export const DEFAULT_SPEAK_LANGUAGE = "en";

export const SPEAK_LANGUAGES: SpeakLanguage[] = [
  {
    code: "en",
    name: "English",
    label: "English",
    approve: [
      "yes", "yeah", "yep", "yup", "sure", "ok", "okay", "approve", "approved", "confirm",
      "confirmed", "allow", "go ahead", "do it", "send it", "please do", "sounds good",
      "affirmative",
    ],
    decline: [
      "no", "nope", "nah", "don t", "do not", "cancel", "stop", "deny", "denied",
      "decline", "reject", "never mind", "nevermind", "negative", "hold off",
    ],
    approvalAsk: "Say yes to approve, or no to cancel.",
    optionsLead: "Your options are:",
    oneMoment: "One moment.",
  },
  {
    code: "es",
    name: "Spanish",
    label: "Español",
    approve: [
      "sí", "claro", "vale", "de acuerdo", "adelante", "hazlo", "dale", "apruebo",
      "aprobar", "aprobado", "confirmo", "confirmar", "envíalo", "por supuesto",
    ],
    decline: [
      "no", "cancela", "cancelar", "cancelo", "detente", "rechazo", "rechazar", "denegar",
      "espera", "esperar", "todavía no", "mejor no", "nunca",
    ],
    approvalAsk: "Di sí para aprobar, o no para cancelar.",
    optionsLead: "Tus opciones son:",
    oneMoment: "Un momento.",
  },
  {
    code: "fr",
    name: "French",
    label: "Français",
    approve: [
      "oui", "ouais", "d accord", "bien sûr", "vas y", "allez y", "approuve", "approuver",
      "approuvé", "confirme", "confirmer", "confirmé", "envoie le", "fais le", "c est bon",
      "parfait",
    ],
    decline: [
      "non", "pas", "annule", "annuler", "arrête", "arrêter", "refuse", "refuser",
      "attends", "attendez", "laisse tomber", "jamais",
    ],
    approvalAsk: "Dites oui pour approuver, ou non pour annuler.",
    optionsLead: "Vos options sont :",
    oneMoment: "Un instant.",
  },
  {
    code: "de",
    name: "German",
    label: "Deutsch",
    approve: [
      "ja", "jawohl", "klar", "in ordnung", "einverstanden", "genehmigt", "genehmigen",
      "bestätigt", "bestätigen", "mach das", "mach es", "gerne", "sicher", "natürlich",
    ],
    decline: [
      "nein", "nee", "nö", "nicht", "kein", "keine", "abbrechen", "stopp", "ablehnen",
      "abgelehnt", "lass das", "lass es", "warte", "warten", "niemals",
    ],
    approvalAsk: "Sagen Sie Ja zum Genehmigen, oder Nein zum Abbrechen.",
    optionsLead: "Ihre Optionen sind:",
    oneMoment: "Einen Moment.",
  },
  {
    code: "hi",
    name: "Hindi",
    label: "हिन्दी",
    approve: [
      "हाँ", "हां", "हा", "जी हाँ", "जी हां", "ठीक है", "ठीक", "बिल्कुल", "बिलकुल",
      "ज़रूर", "जरूर", "कर दो", "कर दीजिए", "भेज दो", "भेज दीजिए", "मंज़ूर", "मंजूर",
      "स्वीकार", "haan", "han", "ji haan", "theek hai", "thik hai", "bilkul", "zaroor",
      "kar do", "bhej do",
    ],
    decline: [
      "नहीं", "नही", "ना", "न", "मत", "रद्द", "रुको", "रुकिए", "रहने दो", "बंद करो",
      "nahi", "nahin", "na", "mat", "ruko", "rehne do",
    ],
    approvalAsk: "मंज़ूरी के लिए हाँ कहें, या रद्द करने के लिए नहीं।",
    optionsLead: "आपके विकल्प हैं:",
    oneMoment: "एक पल।",
  },
  {
    code: "ru",
    name: "Russian",
    label: "Русский",
    approve: [
      "да", "ага", "угу", "конечно", "хорошо", "ладно", "окей", "ок", "давай", "одобряю",
      "одобрить", "подтверждаю", "подтвердить", "разрешаю", "отправляй", "отправь",
      "согласен", "согласна", "делай",
    ],
    decline: [
      "нет", "не", "неа", "отмена", "отмени", "отменить", "стоп", "стой", "отклонить",
      "отклоняю", "запрещаю", "подожди", "подождите", "никогда",
    ],
    approvalAsk: "Скажите «да», чтобы одобрить, или «нет», чтобы отменить.",
    optionsLead: "Ваши варианты:",
    oneMoment: "Одну минуту.",
  },
  {
    code: "pt",
    name: "Portuguese",
    label: "Português",
    approve: [
      "sim", "claro", "pode sim", "pode ser", "pode mandar", "tá bom", "ta bom",
      "tudo bem", "de acordo", "aprovo", "aprovar", "aprovado", "confirmo", "confirmar",
      "manda", "vai em frente", "com certeza",
    ],
    decline: [
      "não", "nao", "cancela", "cancelar", "pare", "parar", "negar", "recuso", "recusar",
      "espera", "esperar", "deixa", "nunca",
    ],
    approvalAsk: "Diga sim para aprovar, ou não para cancelar.",
    optionsLead: "Suas opções são:",
    oneMoment: "Um momento.",
  },
  {
    code: "ja",
    name: "Japanese",
    label: "日本語",
    spaceless: true,
    approve: [
      "はい", "ええ", "うん", "オーケー", "オッケー", "いいよ", "いいですよ", "お願いします", "お願い", "承認", "許可", "どうぞ",
      "進めて", "やって", "送って", "了解",
    ],
    decline: [
      "いいえ", "いや", "ううん", "だめ", "ダメ", "駄目", "やめて", "やめ", "キャンセル", "中止", "拒否", "却下", "待って",
      "ストップ", "しないで", "結構です", "いらない",
    ],
    approvalAsk: "承認する場合は「はい」、キャンセルする場合は「いいえ」と言ってください。",
    optionsLead: "選択肢は次のとおりです：",
    oneMoment: "少々お待ちください。",
  },
  {
    code: "it",
    name: "Italian",
    label: "Italiano",
    approve: [
      "sì", "certo", "certamente", "va bene", "d accordo", "approvo", "approva",
      "approvato", "confermo", "conferma", "procedi", "fallo", "invialo", "perfetto",
    ],
    decline: [
      "no", "non", "annulla", "annullare", "ferma", "fermati", "rifiuta", "rifiuto",
      "nega", "aspetta", "aspettare", "lascia stare", "lascia perdere", "mai",
    ],
    approvalAsk: "Di' sì per approvare, o no per annullare.",
    optionsLead: "Le opzioni sono:",
    oneMoment: "Un momento.",
  },
  {
    code: "nl",
    name: "Dutch",
    label: "Nederlands",
    approve: [
      "ja", "jazeker", "zeker", "oké", "oke", "prima", "akkoord", "goed", "doe maar",
      "ga je gang", "goedkeuren", "goedgekeurd", "bevestig", "bevestigen", "verstuur",
      "natuurlijk",
    ],
    decline: [
      "nee", "neen", "niet", "geen", "annuleer", "annuleren", "weiger", "weigeren",
      "afwijzen", "wacht", "wachten", "laat maar", "nooit",
    ],
    approvalAsk: "Zeg ja om goed te keuren, of nee om te annuleren.",
    optionsLead: "Je opties zijn:",
    oneMoment: "Een ogenblik.",
  },
];

/** A supported code: lowercased, locale subtag dropped, English when unknown. */
export function normalizeSpeakLanguage(code: string | null | undefined): string {
  const bare = (code ?? "").trim().toLowerCase().split("-")[0];
  return SPEAK_LANGUAGES.some((l) => l.code === bare) ? bare : DEFAULT_SPEAK_LANGUAGE;
}

export function speakLanguage(code: string | null | undefined): SpeakLanguage {
  const normalized = normalizeSpeakLanguage(code);
  return SPEAK_LANGUAGES.find((l) => l.code === normalized) ?? SPEAK_LANGUAGES[0];
}
