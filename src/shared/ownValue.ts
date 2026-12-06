/** Text keys are data, including names inherited from Object.prototype.
 * Keep this guard at consumers: IPC/JSON and object spreads can restore a
 * normal prototype even when the producer uses a null-prototype dictionary.
 */
export function ownValue<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}
