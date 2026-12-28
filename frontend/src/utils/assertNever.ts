/** The default of a switch that names every case: a case added later fails to compile there. */
export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${String(value)}`);
}
