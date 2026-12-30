/** PHP is handled in centavos as integers everywhere. Floats never touch money. */

export const PESO = 100;

export function pesosToCentavos(pesos: number): number {
  if (!Number.isFinite(pesos)) throw new Error('Amount is not a finite number');
  const centavos = Math.round(pesos * PESO);
  if (!Number.isSafeInteger(centavos)) throw new Error('Amount is out of range');
  return centavos;
}

export function formatPeso(centavos: number): string {
  const sign = centavos < 0 ? '-' : '';
  const abs = Math.abs(centavos);
  const whole = Math.floor(abs / PESO).toLocaleString('en-PH');
  const frac = String(abs % PESO).padStart(2, '0');
  return `${sign}₱${whole}.${frac}`;
}
