import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";

// A stable tint per person, drawn from the brand accents, so lists are easy to scan.
const TINTS = [
  "bg-lavender/18 text-lavender",
  "bg-electric/18 text-electric",
  "bg-status-ready/16 text-status-ready",
  "bg-status-risk/16 text-status-risk",
];

function tint(name: string) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return TINTS[Math.abs(hash) % TINTS.length];
}

export function PersonAvatar({
  name,
  src,
  size = "default",
  className,
}: {
  name: string;
  src?: string | null;
  size?: "sm" | "default" | "lg";
  className?: string;
}) {
  return (
    // Decorative: the person's name is always shown next to the avatar.
    <Avatar size={size} className={className} aria-hidden>
      {src ? <AvatarImage src={src} alt="" /> : null}
      <AvatarFallback className={cn("text-[0.7rem] font-semibold", tint(name))}>{initials(name)}</AvatarFallback>
    </Avatar>
  );
}
