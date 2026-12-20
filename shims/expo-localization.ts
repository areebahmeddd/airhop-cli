// expo-localization for Node: always English.
//
// The CLI's own commands and screens are written in English, and the rows
// Airhop renders through its catalog (system lines such as "you were added to
// a group") have to read in the same language beside them. A terminal also
// draws Arabic, Persian and Urdu left to right, so the right-to-left locales
// Airhop ships would come out reversed here.

export interface Locale {
  languageTag: string;
  languageCode: string | null;
  regionCode: string | null;
  textDirection: "ltr" | "rtl" | null;
}

export function getLocales(): Locale[] {
  return [
    {
      languageTag: "en-US",
      languageCode: "en",
      regionCode: "US",
      textDirection: "ltr",
    },
  ];
}
