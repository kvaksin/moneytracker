// Decides which shop names may be offered for AI sorting. Shared by the server and the import screen.
// Transfers are never eligible, because they name people. Card payments can be too (a doctor, a
// sole trader), so likely ones are flagged and the user confirms the exact list.
export const MAX_NAMES = 60;
const TRANSFER = /^(?:transfer |payment |sent |received )?(?:to|from) |top.?up|deposit|@/;
const TITLE = /(?:^|\s)(?:dr|dott|ssa|prof|mr|mrs|ms|mme|mlle|herr|frau|sig|me)(?:\s|$)/;
const FIRST_NAMES = new Set(`adam adelie alain alessandra alessandro alex alexander alexandra alexandre alice amandine ana anastasia andrea andreas andrei andrew anna anne antoine antonio arthur bart benoit bernard bob boris bruno camille carlo carlos caroline catherine charles charlotte chiara chris christian christine christophe claire claude daniel david denis diana didier dimitri dirk dmitry elena elisabeth elise emma eric eva fabio fabrice filip florence francesca francesco francois frank frederic gabriel george georges gerard gilles giovanni giulia giuseppe greg guillaume guy hans helena helene henri hugo igor irina iryna isabelle ivan jacques jan jean jeroen joao johan john jonas jose joseph juan julia julie julien karin karl katarzyna katerina kevin kim konstantin koen kristof laura laurent lea lena leo lisa lora louis luc luca lucas lucia luis maksim marc marco marcel maria mariia marie mario mark markus marta martin martine mary matteo mathieu max michael michel michele mikhail mohamed monika nadia nathalie nicolas nicole nikolai nikolas noel nora oleg olga oliver olivier oksana pablo paola paolo pascal patrick paul pavel pedro peter petra philippe pierre pieter piotr raphael rebecca renaud robert roberto ruben sabine sandra sara sarah sebastien serge sergei simon sofia sophie stefan stephane stephanie steven svetlana sylvie tatiana thierry thomas tim tom valerie vera veronique victor viktor vincent vladimir walter wim xavier yana yves yulia`.split(' '));

export const canSend = (merchant) => !!merchant && !TRANSFER.test(merchant);
export function looksLikePerson(merchant) {
  const words = merchant.split(/[^\p{L}]+/u).filter(Boolean);
  return TITLE.test(merchant) || (words.length >= 2 && words.some((w) => FIRST_NAMES.has(w)));
}
