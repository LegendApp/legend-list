export const timestamp = () => performance.now();

export function cancelFrame(ticket?: number) {
    if (ticket !== undefined) cancelAnimationFrame(ticket);
}
