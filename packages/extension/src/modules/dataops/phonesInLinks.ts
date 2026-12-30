/**
 * The phone numbers of a record a link of its text gives as such:
 * "https://wa.me/33612345678", "https://shop.example/?tel=0612345678". Any
 * other digits of a link are its own, a file's or an order's, and stay:
 * "/case/0612345678", "nonce=0612345678".
 *
 * Pure: a text in, where they stand out.
 */

/** What a link says before a number to call or to write to: a messaging service's page, or the name of its question. */
const SAID = String.raw`(?:wa\.me\/|(?<=[?&/;])(?:tel|phone|mobile|msisdn|telephone|phone_?number|telefon|telefono|mobil|movil|celular|whatsapp|sms|call)[=/:])`;

/** The number after it, an escape read as its sign. */
const NUMBER = new RegExp(
  String.raw`${SAID}\+?((?:\d[\u0001 .-]?){7,16}\d)(?![\p{L}\p{N}])`,
  'giu',
);

/** One of them: where its digits stand, and those alone. */
interface PhoneInALink {
  start: number;
  end: number;
  digits: string;
}

/**
 * Those of some links of a text, first to last; a `+` before one is the link's.
 *
 * @param links - Where they stand in it, start and end.
 */
export function phonesInLinks(
  text: string,
  links: ReadonlyArray<readonly [number, number]>,
): PhoneInALink[] {
  return links.flatMap(([from, to]) =>
    Array.from(text.slice(from, to).matchAll(NUMBER), ({ 0: all, 1: number, index }) => {
      const end = from + index + all.length;
      return { start: end - number.length, end, digits: number.replace(/\D/g, '') };
    }),
  );
}
