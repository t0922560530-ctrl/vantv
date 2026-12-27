# Keep WebView JavascriptInterface methods for vantv AndroidDownloadBridge
-keepattributes *Annotation*
-keepclassmembers class com.vantv.app.AndroidDownloadBridge {
    @android.webkit.JavascriptInterface <methods>;
    public *;
}
-keep class com.vantv.app.AndroidDownloadBridge {
    public *;
}
