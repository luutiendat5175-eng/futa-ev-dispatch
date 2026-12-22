export const employeeCodeKey = (value: string) => value.trim().toUpperCase();
export const employeeAuthEmail = (value: string) => `${employeeCodeKey(value).toLowerCase()}@noibo.local`;
export const activationCodeKey = (value: string) => value.replace(/[\s-]/g, '').toUpperCase();
export const validActivationCode = (value: string) => /^[A-F0-9]{24}$/.test(value);
export const minimumPasswordLength = 12;
export const passwordRequirements = 'Dùng ít nhất 12 ký tự, tối đa 72 byte.';

export function validNewPassword(value: string) {
  return [...value].length >= minimumPasswordLength && new TextEncoder().encode(value).length <= 72;
}
