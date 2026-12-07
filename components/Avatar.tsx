import { FiAvatar, AvatarInfo } from '@/lib/avatar';

/** Round avatar (FiAvatar::render). `info` comes from FiAvatar.info(). */
export function Avatar({
  info,
  size = 40,
  photoUrl = '/avatar',
  extraClass = '',
}: {
  info: AvatarInfo;
  size?: number;
  photoUrl?: string;
  extraClass?: string;
}) {
  return (
    <span
      className={`fi-avatar ${extraClass}`.trim()}
      style={{ width: size, height: size }}
      data-fi-avatar=""
      dangerouslySetInnerHTML={{ __html: FiAvatar.inner(info, size, photoUrl) }}
    />
  );
}

/** The small avatar in the navigation bar. */
export async function NavAvatar({ userId }: { userId: number }) {
  const info = await FiAvatar.info(userId);
  return <Avatar info={info} size={30} photoUrl="/avatar" />;
}
