// A refusal shaped like a React Native native-module rejection: an Error with
// a string `code`, which is what Airhop's radio controller reads (it latches
// UNSUPPORTED from startAdvertising, for one).

export type RadioErrorCode =
  | "UNSUPPORTED"
  | "RADIO_OFF"
  | "PERMISSION_DENIED"
  | "BLE_ERROR"
  | "WRITE_BUSY"
  | "UNKNOWN_LINK"
  | "NOT_SUBSCRIBED"
  | "NOT_READY"
  | "INVALID_DATA";

export class RadioError extends Error {
  constructor(
    readonly code: RadioErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RadioError";
  }
}
