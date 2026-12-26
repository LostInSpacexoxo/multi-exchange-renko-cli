#!/usr/bin/env node
import { command } from "./command.js";
import { UserError } from "./errors.js";

try {
  const { output, code } = await command(process.argv.slice(2));
  console.log(output);
  process.exitCode = code;
} catch (e) {
  // Never echo raw arguments, SDK errors or request details.
  console.error(
    e instanceof UserError
      ? e.message
      : "Request failed. Check market, inputs and journal availability.",
  );
  process.exitCode = 1;
}
