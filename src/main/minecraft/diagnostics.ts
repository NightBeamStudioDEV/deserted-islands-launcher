// Startup diagnostics: turn crashes and exit codes into a plain sentence plus a recovery action.
export type RecoveryAction = "open-logs" | "reinstall-java" | "repair" | "lower-preset" | "lower-memory" | "update-drivers" | "none";
export interface Diagnosis {
  id: string;
  message: string;
  action: RecoveryAction;
}

// Windows NTSTATUS codes as the signed 32-bit exit codes Node reports.
const WIN_ACCESS_VIOLATION = -1073741819; // 0xC0000005
const WIN_STACK_BUFFER = -1073740791; // 0xC0000409
const WIN_JVM_MEMORY = -805306369; // 0xCFFFFFFF
const WIN_NO_MEMORY = -1073741801; // 0xC0000017

export function diagnoseExit(code: number | null, signal: string | null, recentLog: string): Diagnosis | null {
  const log = recentLog;
  if (/UnsupportedClassVersionError|compiled by a more recent version of the Java Runtime/i.test(log)) {
    return { id: "java-version", message: "Java could not run the game. The launcher can reinstall it.", action: "reinstall-java" };
  }
  if (/Could not create the Java Virtual Machine|Invalid maximum heap size|Could not reserve enough space|Error occurred during initialization of VM/i.test(log)) {
    return { id: "jvm-init", message: "Java could not reserve enough memory. Lower the memory setting and try again.", action: "lower-memory" };
  }
  if (/OutOfMemoryError|java\.lang\.OutOfMemory/i.test(log) || code === WIN_NO_MEMORY || code === WIN_JVM_MEMORY || code === 137 || signal === "SIGKILL") {
    return { id: "oom", message: "The game ran out of memory. Lower the visual preset or raise the memory setting.", action: "lower-preset" };
  }
  if (/GLFW error 65542|WGL: The driver does not appear to support OpenGL|GLFW error 65543|Pixel format not accepted|OpenGL.*(not supported|unavailable)|Failed to create (the )?window|No OpenGL context/i.test(log)) {
    return { id: "opengl", message: "Your graphics driver does not support the OpenGL version the game needs. Update your graphics drivers.", action: "update-drivers" };
  }
  if (code === WIN_ACCESS_VIOLATION || code === WIN_STACK_BUFFER || /EXCEPTION_ACCESS_VIOLATION|SIGSEGV|A fatal error has been detected by the Java Runtime/i.test(log)) {
    return { id: "native-crash", message: "The game crashed inside the graphics driver or Java. Update your graphics drivers or switch to the Performance preset.", action: "lower-preset" };
  }
  if (/UnsatisfiedLinkError|Failed to locate library|Unable to load library|lwjgl.*(not found|failed)/i.test(log)) {
    return { id: "natives", message: "Some game files are missing or damaged. They need to be downloaded again.", action: "repair" };
  }
  if (/Missing or unsupported mandatory dependencies|Incompatible mod set|net\.fabricmc\.loader\.impl\.FormattedException|ClassNotFoundException|NoClassDefFoundError/i.test(log)) {
    return { id: "mods", message: "Some game files were changed or damaged. They need to be downloaded again.", action: "repair" };
  }
  if (code !== null && code !== 0) {
    return { id: "crash", message: "Minecraft closed unexpectedly.", action: "open-logs" };
  }
  return null;
}
