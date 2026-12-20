package test.moa.smoke;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import com.sidetool.moa.android.apk.ApkHost;
import com.sidetool.moa.android.apk.ApkHostKt;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.Socket;
import java.nio.file.Files;
import java.security.MessageDigest;
import org.json.JSONObject;

/** Self-instrumentation of the disposable host. Never attaches to or opens the MOA app. */
public final class Smoke extends Instrumentation {
    @Override public void onCreate(Bundle args) { super.onCreate(args); start(); }

    private static JSONObject rpc(ApkHost host, JSONObject command, JSONObject request) throws Exception {
        try (Socket socket = new Socket("127.0.0.1", host.getPort())) {
            socket.setSoTimeout(20000);
            DataOutputStream out = new DataOutputStream(socket.getOutputStream());
            out.writeBytes(host.getSecret());
            ApkHostKt.sendJson(out, command);
            if (request != null) ApkHostKt.sendJson(out, request);
            JSONObject reply = ApkHostKt.readJson(new DataInputStream(socket.getInputStream()), 65536);
            if (reply.has("error")) throw new AssertionError(reply.getString("error"));
            return reply;
        }
    }

    @Override public void onStart() {
        Bundle report = new Bundle();
        String stage = "host";
        int outcome = Activity.RESULT_CANCELED;
        try (ApkHost host = new ApkHost(getTargetContext())) {
            File temp = new File(host.getDirectory(), "fixture.tmp");
            try (InputStream input = getTargetContext().getAssets().open("fixture.apk")) {
                Files.copy(input, temp.toPath());
            }
            StringBuilder hex = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(temp.toPath())))
                hex.append(String.format("%02x", b & 255));
            String digest = hex.toString();
            File apk = new File(host.getDirectory(), digest + "-" + digest + ".apk");
            if (!temp.renameTo(apk) || !apk.setReadOnly()) throw new AssertionError("fixture copy");
            stage = "inspect";
            JSONObject command = new JSONObject().put("op", "inspect").put("id", digest).put("digest", digest);
            JSONObject meta = rpc(host, command, null);
            if (!meta.getString("pkg").equals("test.moa.fixture") || meta.getInt("code") != 1 ||
                !meta.getString("version").equals("16.1") || meta.getJSONArray("signers").length() != 1)
                throw new AssertionError("manifest");
            report.putString("signer", meta.getJSONArray("signers").getString(0));

            stage = "describe";
            command.put("op", "invoke");
            JSONObject params = new JSONObject();
            JSONObject request = new JSONObject().put("entry", meta.getString("entry"))
                .put("method", "describe").put("params", params).put("state", "{}");
            JSONObject source = rpc(host, command, request).getJSONArray("result").getJSONObject(0);
            if (!source.getString("name").equals("Offline")) throw new AssertionError("source");
            stage = "list";
            params.put("sourceId", source.getString("id")).put("mode", "popular").put("page", 7);
            JSONObject page = rpc(host, command, request.put("method", "list")).getJSONObject("result");
            JSONObject row = page.getJSONArray("items").getJSONObject(0);
            if (page.getBoolean("hasNextPage") || !row.getString("title").equals("Offline 7") ||
                !row.getString("url").equals("/offline/7")) throw new AssertionError("page");
            report.putString("moa_smoke", "PASS");
            outcome = Activity.RESULT_OK;
        } catch (Throwable failure) {
            report.putString("moa_smoke", "FAIL " + stage + " " + failure);
        }
        finish(outcome, report);
    }
}
