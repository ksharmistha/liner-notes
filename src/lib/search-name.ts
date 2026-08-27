/**
 * Normalises an artist name into the form used for searching.
 *
 * Lowercased and stripped of diacritics, because people type "bjork" and
 * "Bjork" far more often than "Björk", and "beyonce" rather than "Beyoncé".
 * The same function runs at seed time (to build `Artist.searchName`) and at
 * query time (on whatever was typed), so the two can never drift apart —
 * which is the whole reason it lives in one shared module rather than being
 * written twice.
 */
export function toSearchName(value: string): string {
  return value
    .normalize("NFD")
    // Combining marks: é -> e, ö -> o, ñ -> n.
    .replace(/[\u0300-\u036f]/g, "")
    // Characters with no decomposition of their own.
    .replace(/ø/gi, "o")
    .replace(/æ/gi, "ae")
    .replace(/ð/gi, "d")
    .replace(/þ/gi, "th")
    .replace(/ł/gi, "l")
    // Typographic dashes down to a plain hyphen, so a name written with a non-ASCII
    // dash still matches what someone types on a normal keyboard.
    .replace(/[\u2010-\u2015]/g, "-")
    // Apostrophes and periods are dropped rather than normalised: people type
    // "dangelo" and "anderson paak" at least as often as "D'Angelo" and
    // "Anderson .Paak", and removing them on both sides makes either work.
    .replace(/['\u2018\u2019\u02bc.]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
