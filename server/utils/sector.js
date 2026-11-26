/**
 * Islamabad sector helpers.
 *
 * Storage form is the sector CODE only: uppercase, one hyphen before the
 * digits ("F-7", "G-11"). The market label ("F-7 Markaz") is display-only and
 * lives in a restaurant's `area`, so a coverage lookup compares like with
 * like. Every sector written to or read from the database goes through
 * `normaliseSector`, otherwise a search for "f7" would never match a stored
 * "F-7".
 *
 * The domain changed from UK postcodes to Islamabad sectors, but people still
 * type them several ways, so normalisation is deliberately tolerant rather
 * than a strict shape match.
 */

const normaliseSector = (sector) => {
  let s = String(sector || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
  s = s.replace(/\s*-\s*/g, '-');              // "F - 7"  -> "F-7"
  s = s.replace(/^([A-Z]{1,2})(\d)/, '$1-$2'); // "F7"    -> "F-7"
  return s.split(' ')[0];                      // drop any "Markaz" suffix
};

/** Canonical display form. Kept for API symmetry with the old postcode util. */
const formatSector = (sector) => normaliseSector(sector);

/**
 * Loose shape check — a letter group, a hyphen and one or two digits. This is
 * a sanity check, not a coverage test: use `Restaurant#servesSector` to decide
 * whether a restaurant actually delivers to the given sector.
 */
const isValidSectorShape = (sector) => /^[A-Z]{1,2}-\d{1,2}$/.test(normaliseSector(sector));

/**
 * Mongoose setter: normalises on write, so docs seeded or imported with
 * " f7 " still match lookups for "F-7".
 */
const sectorSetter = (value) => normaliseSector(value);

export { normaliseSector, formatSector, isValidSectorShape, sectorSetter };
export default normaliseSector;
