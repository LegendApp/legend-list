// Sizes are non-negative. Store the origin in the sign bit so both grid cells
// and packed blocks retain cached zeros without another tag or allocation.
export function sampleSize(size: number, measured: boolean) {
    return measured ? Math.abs(size) : -Math.abs(size);
}

export function isMeasured(value: number | undefined) {
    return value !== undefined && (value > 0 || Object.is(value, 0));
}

export class Samples {
    count = 0;
    positive = 0;
    sum = 0;
    total = 0;

    get positiveAverage() {
        return this.positive ? this.sum / this.positive : undefined;
    }

    add(value: number, delta: number) {
        this.total += delta * Math.abs(value);
        if (isMeasured(value)) {
            this.count += delta;
            this.positive += value > 0 ? delta : 0;
            this.sum = this.positive ? this.sum + delta * value : 0;
        }
    }
}
