"use client";
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { requestShowFollowing } from '@/lib/following-events';

/** Keep previously saved links useful while the list now opens as a dialog. */
export default function FollowingRedirect() {
  const router = useRouter();
  useEffect(() => { router.replace('/'); requestShowFollowing(); }, [router]);
  return null;
}
