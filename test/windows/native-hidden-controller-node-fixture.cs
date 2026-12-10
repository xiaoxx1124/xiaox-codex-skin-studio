using System;
using System.IO;
using System.Text;

public static class NodeFixture
{
    public static int Main(string[] args)
    {
        if (Environment.GetEnvironmentVariable("XIAOX_CONTROLLER_FIXTURE") == "wait") System.Threading.Thread.Sleep(5000);
        StringBuilder result = new StringBuilder("{\"arguments\":[");
        for (int index = 0; index < args.Length; index++)
        {
            if (index > 0) result.Append(',');
            result.Append('"').Append(args[index].Replace("\\", "\\\\").Replace("\"", "\\\"")).Append('"');
        }
        result.Append("],\"nodeOptions\":").Append(Json(Environment.GetEnvironmentVariable("NODE_OPTIONS")))
            .Append(",\"nodePath\":").Append(Json(Environment.GetEnvironmentVariable("NODE_PATH"))).Append('}');
        File.WriteAllText(Environment.GetEnvironmentVariable("XIAOX_CONTROLLER_OBSERVATION"), result.ToString(), new UTF8Encoding(false));
        File.WriteAllText(Environment.GetEnvironmentVariable("XIAOX_CONTROLLER_OBSERVATION") + ".pid", System.Diagnostics.Process.GetCurrentProcess().Id.ToString());
        return Environment.GetEnvironmentVariable("XIAOX_CONTROLLER_FIXTURE") == "nonzero"
            || Environment.GetEnvironmentVariable("XIAOX_CONTROLLER_FIXTURE") == "wait" ? 37 : 0;
    }

    private static string Json(string value)
    {
        return value == null ? "null" : "\"" + value.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
    }
}
