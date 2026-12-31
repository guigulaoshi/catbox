// 本机 JDK：跑安卓那几块纯 Java 的测试用；没装就跳过
import { existsSync } from 'node:fs';
import path from 'node:path';

export const exe = n => (process.platform === 'win32' ? `${n}.exe` : n);
export const jdkBin = [process.env.JAVA_HOME, '/opt/homebrew/opt/openjdk@17', '/usr/lib/jvm/default-java'].filter(Boolean).map(d => path.join(d, 'bin')).find(d => existsSync(path.join(d, exe('javac'))));
export const noJdk = jdkBin ? false : '没装 JDK';
