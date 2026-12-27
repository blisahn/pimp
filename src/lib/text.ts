/** Ignores case, accents and the dotted/dotless i, so "inter" finds "InterMaths" and "turkce" finds "Türkçe". */
function fold(text: string) {
  return text.toLocaleLowerCase("tr").normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ı", "i");
}

export function matcher(query: string) {
  const term = fold(query.trim());
  return (text: string) => fold(text).includes(term);
}
