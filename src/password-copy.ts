export const privacyLockLabel = ['隐私锁', 'Privacy Lock'] as const;

export type LockMode = 'enroll' | 'revoke' | 'setup' | 'unlock' | 'enable' | 'change' | 'disable';
type Translate = (zh: string, en: string) => string;

export function passwordDescription(t: Translate, mode: LockMode, mobile: boolean, touch: boolean, hasHint: boolean): string {
  switch (mode) {
    case 'unlock': return '';
    case 'setup': return t('为这台 Mac 上的文库设置密码。其他设备需单独设置。',
      'Set a password for this library on this Mac. Other devices use their own passwords.');
    case 'enable': return mobile ? ''
      : t('此密码用于解锁这台电脑上的文库。',
        'This password unlocks this library on this computer.');
    case 'change': {
      const effects: string[] = [];
      if (hasHint) effects.push(t('原密码提示将被清除。', 'Your old hint will be removed.'));
      if (touch) effects.push(t('更改后需重新开启触控 ID。', 'Enable Touch ID again after changing your password.'));
      return effects.join(t('', ' '));
    }
    case 'disable': return mobile
      ? t('打开此文库时将不再要求输入文库密码。', 'You’ll no longer need a password for this library.')
      : touch ? t('输入当前文库密码，再通过 Mac 验证。关闭后仍可用触控 ID 或 Mac 登录密码解锁。', 'Enter your library password, then verify with your Mac. Touch ID and your Mac login password will still work.')
      : t('这台电脑将不再要求输入文库密码。', 'This library will no longer require a password on this computer.');
    case 'enroll': return t('先输入文库密码，再按系统提示验证指纹。', 'Enter your library password, then confirm with your fingerprint.');
    case 'revoke': return t('下次解锁时，请输入文库密码。', 'Next time, use your library password to unlock.');
  }
}
