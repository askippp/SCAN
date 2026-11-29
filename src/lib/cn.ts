type ClassValue = string | false | null | undefined;

/** Menggabungkan class name dan mengabaikan nilai falsy. */
export function cn(...classes: ClassValue[]): string {
    return classes.filter(Boolean).join(" ");
}