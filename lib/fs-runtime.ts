// Runtime fs helper that prevents static build-time bundlers and file tracers
// (like @vercel/nft) from scanning local/temp/host directories.

const getFs = () => {
    // eslint-disable-next-line no-eval
    return eval('require')('fs');
};

const fsRuntime = {
    existsSync(filePath: string): boolean {
        return getFs().existsSync(filePath);
    },
    readFileSync(filePath: string, options?: any): any {
        return getFs().readFileSync(filePath, options);
    },
    writeFileSync(filePath: string, data: any, options?: any): void {
        return getFs().writeFileSync(filePath, data, options);
    },
    readdirSync(filePath: string, options?: any): any {
        return getFs().readdirSync(filePath, options);
    },
    mkdirSync(filePath: string, options?: any): any {
        return getFs().mkdirSync(filePath, options);
    },
    unlinkSync(filePath: string): void {
        return getFs().unlinkSync(filePath);
    },
    createReadStream(filePath: string, options?: any): any {
        return getFs().createReadStream(filePath, options);
    }
};

export default fsRuntime;
