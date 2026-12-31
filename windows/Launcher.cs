using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

// Windows PowerShell 5.1's Process.Start can pass unrelated pipe handles
// to the server even when all three standard streams are redirected. Use
// CreateProcessW with inheritance disabled and a private readiness pipe.
public static class GraphLauncher {
    [StructLayout(LayoutKind.Sequential)]
    struct Startup {
        public int size;
        public IntPtr reserved, desktop, title;
        public int x, y, width, height, cols, rows, fill, flags;
        public short show, bytes;
        public IntPtr extra, input, output, error;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Child {
        public IntPtr process, thread;
        public int pid, tid;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string exe, StringBuilder cmd, IntPtr processAttrs,
        IntPtr threadAttrs, bool inherit, uint flags, byte[] env, string cwd,
        ref Startup startup, out Child child);

    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll")]
    public static extern uint WaitForSingleObject(SafeProcessHandle process, uint millis);

    public static SafeProcessHandle Start(string exe, string args, string cwd, string[] variables) {
        var env = Encoding.Unicode.GetBytes(String.Join("\0", variables) + "\0\0");
        var cmd = new StringBuilder("\"" + exe + "\" " + args);
        var startup = new Startup { size = Marshal.SizeOf(typeof(Startup)) };
        Child child;
        const uint NoWindow = 0x08000000, UnicodeEnvironment = 0x00000400, BelowNormal = 0x00004000;
        if (!CreateProcessW(exe, cmd, IntPtr.Zero, IntPtr.Zero, false,
                NoWindow | UnicodeEnvironment | BelowNormal, env, cwd, ref startup, out child))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        CloseHandle(child.thread);
        return new SafeProcessHandle(child.process, true);
    }
}
