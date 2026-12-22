const brokerOrigin =
  import.meta.env?.VITE_CREDENTIAL_BROKER_URL ?? "http://localhost:8080";

export function brokerUrl(path: string) {
  return new URL(path, brokerOrigin).href;
}
