import pc from "picocolors";

const BOSTAN_WORDMARK = "B O S T A N";
const TAGLINE = "The app people use to manage AI agents for work";

export function printBostanCliBanner(): void {
  const lines = [
    "",
    pc.bold(pc.cyan(`  ${BOSTAN_WORDMARK}`)),
    pc.blue("  --------------------------------"),
    pc.bold(pc.white(`  ${TAGLINE}`)),
    "",
  ];

  console.log(lines.join("\n"));
}
