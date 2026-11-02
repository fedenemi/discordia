import * as QRCode from 'qrcode';

export type QrMatrix = Readonly<{
  size: number;
  modules: readonly (readonly boolean[])[];
}>;

/**
 * Encode the provisioning URI entirely in the current client process. The
 * returned booleans contain the QR symbol only; callers own presentation and
 * must release both this matrix and the source URI when setup ends.
 */
export function createTwoFactorQrMatrix(provisioningUri: string): QrMatrix {
  const symbol = QRCode.create(provisioningUri, { errorCorrectionLevel: 'M' });
  const size = symbol.modules.size;
  const modules = Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, column) =>
      Boolean(symbol.modules.get(row, column)),
    ),
  );
  return { size, modules };
}
