/** The setup script agents download in setup.md step 4. Bytes are scripts/spooky.sh; setup.md prints their sha256. */
import { cliResponse } from "@/lib/cli-files";

export const GET = () => cliResponse("spooky.sh");
